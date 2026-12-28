/*
 * A Search document's chunks as `search_documents.chunks` holds them: per chunk, in order, one byte that names its
 * column and 128 bits of a hash of its text as written, case included, which decides where a word is split. The text
 * itself stays with the facts. An entry that differs is a chunk to index again, and an entry still equal to that of a
 * chunk cut now is what lets that chunk be shown for a hit of the index.
 */
import { createHash } from "node:crypto";
import { SEARCH_INDEXED_COLUMNS, type ChunkField, type DocType, type SearchChunk } from "./search-documents.js";

const HASH_BYTES = 16;
export const ENTRY_BYTES = 1 + HASH_BYTES;
/** A chunk's full-text rowid is walk_seq(document) * 2^12 + its position. */
export const ORDINAL_BITS = 12;
export const CHUNKS_PER_DOCUMENT = 2 ** ORDINAL_BITS;

/** On the column byte: the work summary's `verification` lines, which the ranking counts together with the gaps. */
const VERIFICATION = 0x80;

export interface ChunkKind {
  /** Its column's place in `SEARCH_INDEXED_COLUMNS`. */
  column: number;
  field: ChunkField;
  weight: number;
  verification: boolean;
}

export function chunkEntry({ column, field, heading, content }: SearchChunk): Buffer {
  const named = column | (field === "workSummary" && heading === "verification" ? VERIFICATION : 0);
  const hash = createHash("sha256").update(content, "utf8").digest();
  return Buffer.concat([Buffer.of(named), hash.subarray(0, HASH_BYTES)]);
}

/** The entries of a stored value, in order. */
export function splitEntries(chunks: Uint8Array): Buffer[] {
  const bytes = Buffer.from(chunks);
  return Array.from({ length: bytes.length / ENTRY_BYTES }, (_, at) =>
    bytes.subarray(at * ENTRY_BYTES, (at + 1) * ENTRY_BYTES),
  );
}

/** The entry at a position of a stored value, empty where it has none. */
export function entryAt(chunks: Uint8Array, position: number): Uint8Array {
  return chunks.subarray(position * ENTRY_BYTES, (position + 1) * ENTRY_BYTES);
}

/** What the first byte of an entry says of a document of this type. */
export function chunkKind(type: DocType, byte: number): ChunkKind {
  const column = byte & ~VERIFICATION;
  const { field, weight } = SEARCH_INDEXED_COLUMNS[type][column]!;
  return { column, field, weight, verification: field === "verificationGaps" || (byte & VERIFICATION) !== 0 };
}

/** The position of the first entry of one of these fields in a stored value, -1 when it has none. */
export function firstEntryOf(type: DocType, chunks: Uint8Array, ...fields: ChunkField[]): number {
  for (let at = 0; at < chunks.length; at += ENTRY_BYTES) {
    if (fields.includes(chunkKind(type, chunks[at]!).field)) return at / ENTRY_BYTES;
  }
  return -1;
}
