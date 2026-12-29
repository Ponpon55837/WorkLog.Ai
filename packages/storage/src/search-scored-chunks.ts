/* The chunks a full-text match hits, with what the ranking reads of each. */
import type { DatabaseSync } from "node:sqlite";
import { byRowid, throughIndex } from "./database-schema.js";
import { prepared } from "./prepared-statements.js";
import type { DocType } from "./search-documents.js";
import { chunkKind, ENTRY_BYTES, ORDINAL_BITS, type ChunkKind } from "./search-entries.js";

const CHUNK_OF_ROWID = `search_fts.rowid & ${2 ** ORDINAL_BITS - 1}`;

export interface ScoredChunk {
  id: number;
  type: DocType;
  docId: string;
  projectId: string;
  date: string;
  kind: ChunkKind;
  /** The match's bm25 times the weight of the chunk's column. */
  score: number;
  /** A raw section whose text an earlier document of the project holds too. */
  repeated: boolean;
}

interface ScoredRow {
  id: number;
  doc_type: DocType;
  doc_id: string;
  project: number;
  /** Absent with a given project, which every row is of. */
  project_id?: string;
  doc_date: string;
  file_weight: number;
  column: string;
  content_hash: string;
  score: number;
}

/**
 * The hits filtered by `scope` (alias `d` for the document, `k` for its Knowledge). The match drives: SQLite plans the
 * FTS table first only when it is the outer loop, and with a plain join and a `doc_type` filter it drove from the
 * documents and re-ran the full-text scan for each. Each hit's document is read by its rowid (`byRowid`), the Knowledge
 * through its primary key by name (docs/architecture.md, "資料庫沒有規劃器統計"). With a given project the scope compares
 * the document with that project's number, which only a tracked one has (`TRACKED_PROJECT_NUMBER_SQL`), so no project is
 * read per hit; without one the tracked check is a join on the document's project after the document. Cost: one rowid
 * seek per hit, without a given project a project seek per hit, and per hit in scope a Knowledge seek or one for its raw
 * hash. The hits come in the order of their chunks, which is the match's own, so of equal scores a document's first
 * chunk is the one kept. Parameters: the match expression, then the scope's.
 */
function scoredChunksSql(scope: string, givenProject: boolean): string {
  const [projectId, trackedProject] = givenProject
    ? ["", ""]
    : [
        "row_tracked.id AS project_id,",
        `CROSS JOIN ${throughIndex("ux_projects_walk_seq", "row_tracked")}
      ON row_tracked.walk_seq = d.project AND row_tracked.status = 'tracked'`,
      ];
  return `SELECT search_fts.rowid AS id, d.doc_type, d.doc_id, d.project, ${projectId} d.doc_date, d.file_weight,
           hex(substr(d.chunks, (${CHUNK_OF_ROWID}) * ${ENTRY_BYTES} + 1, 1)) AS column,
           hex(raw.content_hash) AS content_hash, -bm25(search_fts) AS score
    FROM search_fts
    CROSS JOIN ${byRowid("search_documents", "d")} ON d.walk_seq = search_fts.rowid >> ${ORDINAL_BITS}
    ${trackedProject}
    LEFT JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON d.doc_type = 'knowledge' AND k.id = d.doc_id
    LEFT JOIN ${byRowid("search_raw_chunks", "raw")} ON d.doc_type = 'session' AND raw.id = search_fts.rowid
    WHERE search_fts MATCH ? AND ${scope}
    ORDER BY search_fts.rowid`;
}

const copyKey = (project: number, hash: string): string => `${hash}${project}`;

/**
 * The ids of the raw chunks that are the first of their project with their text, by date, document and position, for
 * the texts given. Every copy of a text is read once whatever the number of hits: O(copies log copies).
 */
function firstCopies(db: DatabaseSync, hashes: ReadonlySet<string>): Map<string, number> {
  const first = new Map<string, number>();
  if (hashes.size === 0) return first;
  const copies = db
    .prepare(
      `SELECT raw.id, d.project, wanted.value AS hash
       FROM json_each(?) wanted
       CROSS JOIN ${throughIndex("idx_search_raw_chunks_hash", "raw")} ON raw.content_hash = unhex(wanted.value)
       CROSS JOIN ${byRowid("search_documents", "d")} ON d.walk_seq = raw.id >> ${ORDINAL_BITS}
       ORDER BY d.doc_date, d.doc_id, raw.id`,
    )
    .iterate(JSON.stringify([...hashes])) as Iterable<{ id: number; project: number; hash: string }>;
  for (const { id, project, hash } of copies) {
    const key = copyKey(project, hash);
    if (!first.has(key)) first.set(key, id);
  }
  return first;
}

/** The hits in `scope`; with `projectId` the scope holds that project's number, so every hit is of it. */
export function scoredChunks(
  db: DatabaseSync,
  match: string,
  scope: { clause: string; parameters: string[] },
  projectId?: string,
): ScoredChunk[] {
  const sql = scoredChunksSql(scope.clause, projectId !== undefined);
  const rows = prepared(db, sql).all(match, ...scope.parameters) as unknown as ScoredRow[];
  const first = firstCopies(db, new Set(rows.map((row) => row.content_hash).filter((hash) => hash !== "")));
  return rows.map((row) => {
    const kind = chunkKind(row.doc_type, Number.parseInt(row.column, 16));
    const weight = kind.weight * (kind.field === "changedFiles" ? row.file_weight : 1);
    return {
      id: row.id,
      type: row.doc_type,
      docId: row.doc_id,
      projectId: projectId ?? row.project_id!,
      date: row.doc_date,
      kind,
      score: Math.max(0, row.score) * weight,
      repeated: kind.field === "raw" && first.get(copyKey(row.project, row.content_hash)) !== row.id,
    };
  });
}
