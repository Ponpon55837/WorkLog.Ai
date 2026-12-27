// The chunks the search index holds, as rows with their text: the index stores an entry per chunk (`search-entries.ts`),
// and the text is that of the document's chunk with this entry now, so a chunk that could not be shown has none.
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { prepareSearchFactReads, searchDocument, type DocType } from "../../packages/storage/src/search-documents.js";
import { chunkEntry, chunkKind, ORDINAL_BITS, splitEntries } from "../../packages/storage/src/search-entries.js";

type DocumentRow = {
  walk_seq: number;
  doc_type: DocType;
  doc_id: string;
  project_id: string;
  doc_date: string;
  file_weight: number;
  chunks: Uint8Array;
};

const WITH_HEADING = new Set(["workSummary", "raw"]);

/** The hash of a raw section's normalized text, when it begins with the one the index stores; the stored one if not. */
function rawHash(content: string, storedHash: string | undefined): string | null {
  const hash = createHash("sha256")
    .update(content.normalize("NFKC").split(/\s+/u).join(" ").trim().toLowerCase())
    .digest("hex");
  return storedHash && hash.startsWith(storedHash) ? hash : (storedHash ?? null);
}

export function indexedChunks(db: DatabaseSync) {
  const reads = prepareSearchFactReads(db);
  const hashes = new Map(
    (
      db.prepare("SELECT id, lower(hex(content_hash)) AS hash FROM search_raw_chunks").all() as Array<{
        id: number;
        hash: string;
      }>
    ).map(({ id, hash }) => [id, hash]),
  );
  const documents = db
    .prepare(
      "SELECT d.*, p.id AS project_id FROM search_documents d LEFT JOIN projects p ON p.walk_seq = d.project ORDER BY 1",
    )
    .all() as unknown as DocumentRow[];
  const rows = documents.flatMap((document) => {
    const current = searchDocument(reads, document.doc_type, document.doc_id)?.chunks ?? [];
    const shown = new Map(current.map((chunk) => [chunkEntry(chunk).toString("hex"), chunk]));
    return splitEntries(document.chunks).map((entry, position) => {
      const id = document.walk_seq * 2 ** ORDINAL_BITS + position;
      const { field, weight } = chunkKind(document.doc_type, entry[0]!);
      // One text under two lists of a work summary has one entry: at rest the chunk is the one at its place.
      const placed = current[position];
      const chunk = placed && chunkEntry(placed).equals(entry) ? placed : shown.get(entry.toString("hex"));
      const content_hash = hashes.has(id) || field === "raw" ? rawHash(chunk?.content ?? "", hashes.get(id)) : null;
      hashes.delete(id);
      return {
        id,
        doc_type: document.doc_type,
        doc_id: document.doc_id,
        project_id: document.project_id,
        field,
        heading: WITH_HEADING.has(field) ? (chunk?.heading ?? null) : null,
        content: chunk?.content ?? null,
        weight: weight * (field === "changedFiles" ? document.file_weight : 1),
        doc_date: document.doc_date,
        content_hash,
      };
    });
  });
  if (hashes.size > 0) throw new Error(`raw hashes of no chunk: ${[...hashes.keys()].join(", ")}`);
  return rows;
}

/** `indexedChunks` as the temporary table `search_chunks`, for a check written in SQL. */
export function chunkTable(db: DatabaseSync): void {
  db.exec(`DROP TABLE IF EXISTS temp.search_chunks;
    CREATE TEMP TABLE search_chunks (id INTEGER PRIMARY KEY, doc_type, doc_id, project_id, field, heading, content,
      weight REAL, doc_date, content_hash, project);
    CREATE INDEX temp.search_chunks_hash ON search_chunks(project_id, content_hash);`);
  const insert = db.prepare("INSERT INTO temp.search_chunks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)");
  for (const row of indexedChunks(db)) insert.run(...Object.values(row));
  db.exec("UPDATE temp.search_chunks SET project = (SELECT p.walk_seq FROM projects p WHERE p.id = project_id)");
}
