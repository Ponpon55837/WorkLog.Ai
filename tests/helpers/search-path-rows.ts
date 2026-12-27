// The paths the search index holds, as a row per document and path with what the document says of it: the index stores
// each path of a project once and the documents that have it by number.
import type { DatabaseSync } from "node:sqlite";
import { pathHash } from "../../packages/storage/src/search-path-keys.js";
import { pathBasename } from "../../packages/storage/src/search-text.js";

export interface SearchPathRow {
  doc_type: "session" | "knowledge";
  doc_id: string;
  project_id: string;
  doc_date: string;
  path: string;
  basename: string;
  weight: number;
}

/** Every column of `SearchPathRow` but the file name, and `project`, the number the index names the project by. */
export const SEARCH_PATH_ROWS_SQL = `SELECT CASE ref.knowledge WHEN 1 THEN 'knowledge' ELSE 'session' END AS doc_type,
    d.doc_id, p.id AS project_id, ref.project, d.doc_date, sp.path, d.file_weight AS weight
  FROM search_path_refs ref
  LEFT JOIN search_paths sp ON sp.project = ref.project AND sp.path_hash = ref.path_hash AND sp.n = ref.n
  LEFT JOIN search_documents d ON d.walk_seq = ref.walk_seq AND d.project = ref.project
  LEFT JOIN projects p ON p.walk_seq = ref.project`;

/** In the byte order of (type, id, path). Refuses a path that no document has. */
export function searchPathRows(db: DatabaseSync): SearchPathRow[] {
  const orphans = db
    .prepare(
      `SELECT path FROM search_paths sp WHERE NOT EXISTS (SELECT 1 FROM search_path_refs ref
         WHERE ref.project = sp.project AND ref.path_hash = sp.path_hash AND ref.n = sp.n)`,
    )
    .all();
  if (orphans.length > 0) throw new Error(`paths of no document: ${JSON.stringify(orphans)}`);
  const rows = db
    .prepare(
      `SELECT doc_type, doc_id, project_id, doc_date, path, weight FROM (${SEARCH_PATH_ROWS_SQL}) ORDER BY 1, 2, 5`,
    )
    .all() as unknown as Array<Omit<SearchPathRow, "basename">>;
  return rows.map(({ path, weight, ...row }) => ({ ...row, path, basename: pathBasename(path), weight }));
}

/** Writes rows no record accounts for, a document not indexed yet as one without a chunk, dated `doc_date`. */
export function insertSearchPaths(
  db: DatabaseSync,
  rows: Iterable<Pick<SearchPathRow, "doc_type" | "doc_id" | "project_id" | "path" | "doc_date">>,
): void {
  const documentOf = db.prepare("SELECT walk_seq FROM search_documents WHERE doc_type = ? AND doc_id = ?");
  const addDocument = db.prepare(
    `INSERT INTO search_documents (walk_seq, doc_type, doc_id, project, doc_date, file_weight, chunks, paths)
     SELECT 1000000 + (SELECT COUNT(*) FROM search_documents), ?, ?, walk_seq, ?, 1, x'', x'' FROM projects WHERE id = ?`,
  );
  const addPath = db.prepare(
    `INSERT INTO search_paths (project, path_hash, n, path)
     SELECT p.walk_seq, $hash, (SELECT COUNT(*) FROM search_paths WHERE project = p.walk_seq AND path_hash = $hash), $path
     FROM projects p WHERE p.id = $project AND NOT EXISTS
       (SELECT 1 FROM search_paths WHERE project = p.walk_seq AND path_hash = $hash AND path = $path)`,
  );
  const addRef = db.prepare(
    `INSERT INTO search_path_refs (knowledge, project, path_hash, n, walk_seq)
     SELECT ?, project, path_hash, n, ? FROM search_paths
     WHERE project = (SELECT walk_seq FROM projects WHERE id = ?) AND path_hash = ? AND path = ?`,
  );
  db.exec("SAVEPOINT search_path_rows");
  for (const { doc_type, doc_id, project_id, path, doc_date } of rows) {
    if (!documentOf.get(doc_type, doc_id)) addDocument.run(doc_type, doc_id, doc_date, project_id);
    const { walk_seq } = documentOf.get(doc_type, doc_id) as { walk_seq: number };
    const hash = pathHash(path);
    addPath.run({ $hash: hash, $path: path, $project: project_id });
    addRef.run(doc_type === "knowledge" ? 1 : 0, walk_seq, project_id, hash, path);
  }
  db.exec("RELEASE search_path_rows");
}

/** Three paths of one hash, and two file names whose paths share a range of hashes, found by trying numbers. */
export const COLLIDING_PATHS = ["src/3378179/index.ts", "src/5126960/index.ts", "src/9508882/index.ts"] as const;
export const COLLIDING_NAMES = ["f43.ts", "f158.ts"] as const;
