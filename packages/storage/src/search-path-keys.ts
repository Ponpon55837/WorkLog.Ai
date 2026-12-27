/*
 * The hash the search index finds a stored path by: 16 bits of its file name, then 32 of the whole path, so a path is
 * one seek and the paths of a file name are one range. It only narrows: a reader checks the text.
 */
import { createHash } from "node:crypto";
import { pathBasename } from "./search-text.js";

export const PATH_HASH_BYTES = 6;
const PATH_BITS = 32;

const digest = (text: string): Buffer => createHash("sha256").update(text, "utf8").digest();

/** The first and the last hash that a path with this file name can have. */
export function basenameHashes(basename: string): readonly [number, number] {
  const first = digest(basename).readUInt16BE(0) * 2 ** PATH_BITS;
  return [first, first + 2 ** PATH_BITS - 1];
}

export function pathHash(path: string): number {
  return basenameHashes(pathBasename(path))[0] + digest(path).readUInt32BE(0);
}
