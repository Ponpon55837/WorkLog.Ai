/*
 * What a hit of the index shows of its document, read in the transaction that found it. The index holds no text: the
 * k-th entry of a column is the k-th chunk of that column (`search-documents.ts` cuts both), so a chunk is shown by
 * cutting its own column again, once and no further than it, and nothing else of the document is read. It is shown when
 * its entry equals the stored one: while the index is behind, a chunk that has changed or moved shows nothing, neither
 * the old text nor another chunk's.
 */
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { preparedOnce, type PrepareOnce } from "./prepared-statements.js";
import { readColumnChunks, type DocType, type SearchChunk } from "./search-documents.js";
import { chunkEntry, CHUNKS_PER_DOCUMENT, chunkKind, entryAt, firstEntryOf } from "./search-entries.js";

export interface ShownDocument {
  /** The chunk of this id, as it reads now. */
  chunk(id: number): SearchChunk | undefined;
  /** What stands for a document no word of which matched: its first summary or body, or else its title. */
  lead(): SearchChunk | undefined;
}

/** Gives the k-th item, taking no more than it needs and none twice. */
function byPosition<Item>(items: Iterator<Item, void>): (k: number) => Item | undefined {
  const taken: Item[] = [];
  return (k) => {
    while (taken.length <= k) {
      const next = items.next();
      if (next.done) break;
      taken.push(next.value);
    }
    return taken[k];
  };
}

export class SearchExcerpts {
  private readonly prepare: PrepareOnce;

  public constructor(db: DatabaseSync) {
    this.prepare = preparedOnce(db);
  }

  public document(type: DocType, id: string): ShownDocument {
    let stored: Uint8Array | undefined;
    const cut = new Map<number, (k: number) => SearchChunk | undefined>();
    const entries = () => (stored ??= this.storedEntries(type, id));
    const chunksOf = (column: number) => {
      let chunks = cut.get(column);
      if (!chunks) cut.set(column, (chunks = byPosition(readColumnChunks(this.prepare, type, id, column))));
      return chunks;
    };
    const shown = (position: number) => {
      const entry = entryAt(entries(), position);
      if (entry.length === 0) return undefined;
      const { column, field } = chunkKind(type, entry[0]!);
      const chunk = chunksOf(column)(position - firstEntryOf(type, entries(), field));
      return chunk && chunkEntry(chunk).equals(entry) ? chunk : undefined;
    };
    return {
      chunk: (chunkId) => shown(chunkId % CHUNKS_PER_DOCUMENT),
      lead: () => {
        const text = firstEntryOf(type, entries(), "summary", "body");
        return shown(text === -1 ? firstEntryOf(type, entries(), "title") : text);
      },
    };
  }

  private storedEntries(type: DocType, id: string): Uint8Array {
    const row = this.prepare(
      `SELECT d.chunks FROM ${throughIndex("sqlite_autoindex_search_documents_1", "d")}
       WHERE d.doc_type = ? AND d.doc_id = ?`,
    ).get(type, id) as { chunks: Uint8Array } | undefined;
    return row?.chunks ?? new Uint8Array();
  }
}
