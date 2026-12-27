/*
 * What a hit of the index shows of its document, read in the transaction that found it. The index holds no text: the
 * document is cut again from the facts, at most once and only when a text is asked for, and a chunk is shown when its
 * entry equals the stored one. While the index is behind, a chunk that no longer reads as it did when it was indexed
 * therefore shows nothing: neither the old text, nor another chunk's.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import {
  prepareSearchFactReads,
  searchDocument,
  type DocType,
  type SearchChunk,
  type SearchFactReads,
} from "./search-documents.js";
import { chunkEntry, CHUNKS_PER_DOCUMENT, chunkKind, splitEntries } from "./search-entries.js";

export interface ShownDocument {
  /** The chunk of this id, as it reads now. */
  chunk(id: number): SearchChunk | undefined;
  /** What stands for a document no word of which matched: its first summary or body, or else its title. */
  lead(): SearchChunk | undefined;
}

export class SearchExcerpts {
  private reads?: SearchFactReads;

  public constructor(private readonly db: DatabaseSync) {}

  public document(type: DocType, id: string): ShownDocument {
    let stored: Buffer[] | undefined;
    let current: SearchChunk[] | undefined;
    const entries = () => (stored ??= this.storedEntries(type, id));
    const shown = (position: number) => {
      const entry = entries()[position];
      if (!entry) return undefined;
      current ??= this.currentChunks(type, id);
      const { field } = chunkKind(type, entry[0]!);
      const same = (chunk: SearchChunk | undefined) => chunk?.field === field && chunkEntry(chunk).equals(entry);
      // It is where it was unless the record changed, and to look elsewhere hashes the text of the whole field.
      const placed = current[position];
      return same(placed) ? placed : current.find(same);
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
    const row = this.db
      .prepare(
        `SELECT d.chunks FROM ${throughIndex("sqlite_autoindex_search_documents_1", "d")}
         WHERE d.doc_type = ? AND d.doc_id = ?`,
      )
      .get(type, id) as { chunks: Uint8Array } | undefined;
    return row ? splitEntries(row.chunks) : [];
  }

  private currentChunks(type: DocType, id: string): SearchChunk[] {
    this.reads ??= prepareSearchFactReads(this.db);
    return searchDocument(this.reads, type, id)?.chunks ?? [];
  }
}
