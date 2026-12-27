/*
 * What a hit of the index shows of its document, read in the transaction that found it. The index holds no text: the
 * k-th entry of a column is the k-th chunk of that column (`search-documents.ts` cuts both), so a chunk is shown by
 * cutting its own column again, once, and nothing else of the document is read. It is shown when its entry equals the
 * stored one: while the index is behind, a chunk that has changed or moved shows nothing, neither the old text nor
 * another chunk's.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { preparedOnce, type PrepareOnce } from "./projector/projector.js";
import { readColumnChunks, type DocType, type SearchChunk } from "./search-documents.js";
import { chunkEntry, CHUNKS_PER_DOCUMENT, chunkKind, splitEntries } from "./search-entries.js";

export interface ShownDocument {
  /** The chunk of this id, as it reads now. */
  chunk(id: number): SearchChunk | undefined;
  /** What stands for a document no word of which matched: its first summary or body, or else its title. */
  lead(): SearchChunk | undefined;
}

export class SearchExcerpts {
  private readonly prepare: PrepareOnce;

  public constructor(db: DatabaseSync) {
    this.prepare = preparedOnce(db);
  }

  public document(type: DocType, id: string): ShownDocument {
    let stored: Buffer[] | undefined;
    const cut = new Map<number, SearchChunk[]>();
    const entries = () => (stored ??= this.storedEntries(type, id));
    const chunksOf = (column: number) => {
      let chunks = cut.get(column);
      if (!chunks) cut.set(column, (chunks = readColumnChunks(this.prepare, type, id, column)));
      return chunks;
    };
    const columnAt = (entry: Buffer) => chunkKind(type, entry[0]!).column;
    const shown = (position: number) => {
      const entry = entries()[position];
      if (!entry) return undefined;
      const column = columnAt(entry);
      const first = entries().findIndex((other) => columnAt(other) === column);
      const chunk = chunksOf(column)[position - first];
      return chunk && chunkEntry(chunk).equals(entry) ? chunk : undefined;
    };
    return {
      chunk: (chunkId) => shown(chunkId % CHUNKS_PER_DOCUMENT),
      lead: () => {
        const first = (...fields: string[]) =>
          entries().findIndex((entry) => fields.includes(chunkKind(type, entry[0]!).field));
        const text = first("summary", "body");
        return shown(text === -1 ? first("title") : text);
      },
    };
  }

  private storedEntries(type: DocType, id: string): Buffer[] {
    const row = this.prepare(
      `SELECT d.chunks FROM ${throughIndex("sqlite_autoindex_search_documents_1", "d")}
       WHERE d.doc_type = ? AND d.doc_id = ?`,
    ).get(type, id) as { chunks: Uint8Array } | undefined;
    return row ? splitEntries(row.chunks) : [];
  }
}
