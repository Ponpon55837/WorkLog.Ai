/*
 * The paths of the search projection. `search_paths` holds each path of a project once, by (hash, n): `n` tells apart
 * the paths that share a hash and is 0 but for those. `search_path_refs` holds which documents have it. A document's
 * `search_documents.paths` is a digest of its paths, which tells that they changed, then the hash of each, which finds
 * the rows it has now. A path leaves with the last document that has it.
 *
 * Which of two paths of one hash is 0 and which is 1 follows the order they came in, so `n` is the one value here that
 * is no function of the facts: "caught up = rebuilt" holds for the paths and their documents, not for that number.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { byRowid } from "../database-schema.js";
import { PATH_HASH_BYTES, pathHash } from "../search-path-keys.js";
import { rebound } from "../prepared-statements.js";
import type { ProjectionRow } from "./projector.js";

const DIGEST_BYTES = 8;

const PATH_KEY = "project = ? AND path_hash = ? AND n = ?";

const hashAt = (position: number): number => DIGEST_BYTES + position * PATH_HASH_BYTES;

export function packPaths(paths: readonly string[]): Buffer<ArrayBuffer> {
  if (paths.length === 0) return Buffer.alloc(0);
  const packed = Buffer.alloc(hashAt(paths.length));
  createHash("sha256").update(JSON.stringify(paths), "utf8").digest().copy(packed, 0, 0, DIGEST_BYTES);
  paths.forEach((path, position) => packed.writeUIntBE(pathHash(path), hashAt(position), PATH_HASH_BYTES));
  return packed;
}

function packedHashes(packed: Uint8Array): Set<number> {
  const bytes = Buffer.from(packed);
  const count = Math.max(0, bytes.length - DIGEST_BYTES) / PATH_HASH_BYTES;
  return new Set(Array.from({ length: count }, (_, position) => bytes.readUIntBE(hashAt(position), PATH_HASH_BYTES)));
}

/** A document as the path tables name it. */
interface Place {
  readonly knowledge: number;
  readonly project: number;
  readonly walkSeq: number;
}

interface HeldPath {
  readonly path: string;
  readonly path_hash: number;
  readonly n: number;
}

const placeOf = (row: ProjectionRow): Place => ({
  knowledge: row.doc_type === "knowledge" ? 1 : 0,
  project: row.project as number,
  walkSeq: row.walk_seq as number,
});

/** The rows a document has: of each of its hashes, the paths it is a document of. */
function heldPaths(db: DatabaseSync, { knowledge, project, walkSeq }: Place, packed: Uint8Array): HeldPath[] {
  const ofHash = db.prepare(
    `SELECT sp.path, sp.path_hash, sp.n FROM ${byRowid("search_paths", "sp")}
     CROSS JOIN ${byRowid("search_path_refs", "ref")} ON ref.knowledge = ${rebound()} AND ref.project = sp.project
       AND ref.path_hash = sp.path_hash AND ref.n = sp.n AND ref.walk_seq = ${rebound()}
     WHERE sp.project = ${rebound()} AND sp.path_hash = ${rebound()}`,
  );
  return [...packedHashes(packed)].flatMap(
    (hash) => ofHash.all(knowledge, walkSeq, project, hash) as unknown as HeldPath[],
  );
}

function removePaths(db: DatabaseSync, { knowledge, project, walkSeq }: Place, held: readonly HeldPath[]): void {
  const removeRef = db.prepare(`DELETE FROM search_path_refs WHERE knowledge = ? AND ${PATH_KEY} AND walk_seq = ?`);
  const anyRef = db.prepare(`SELECT 1 FROM search_path_refs WHERE knowledge IN (0, 1) AND ${PATH_KEY} LIMIT 1`);
  const removePath = db.prepare(`DELETE FROM search_paths WHERE ${PATH_KEY}`);
  for (const { path_hash: hash, n } of held) {
    removeRef.run(knowledge, project, hash, n, walkSeq);
    if (!anyRef.get(project, hash, n)) removePath.run(project, hash, n);
  }
}

/** Finds a path's number among those of its hash: its own, or the first free one, which it is then written with. */
function pathNumbers(db: DatabaseSync, project: number): (hash: number, path: string) => number {
  const ofHash = db.prepare(
    `SELECT n, path FROM search_paths WHERE project = ${rebound()} AND path_hash = ${rebound()} ORDER BY n`,
  );
  const addPath = db.prepare("INSERT INTO search_paths (project, path_hash, n, path) VALUES (?, ?, ?, ?)");
  return (hash, path) => {
    const sharing = ofHash.all(project, hash) as unknown as Array<{ n: number; path: string }>;
    const own = sharing.find((row) => row.path === path);
    if (own) return own.n;
    const gap = sharing.findIndex((row, position) => row.n !== position);
    const n = gap === -1 ? sharing.length : gap;
    addPath.run(project, hash, n, path);
    return n;
  };
}

function addPaths(db: DatabaseSync, { knowledge, project, walkSeq }: Place, paths: readonly string[]): void {
  const numberOf = pathNumbers(db, project);
  const addRef = db.prepare(
    "INSERT INTO search_path_refs (knowledge, project, path_hash, n, walk_seq) VALUES (?, ?, ?, ?, ?)",
  );
  for (const path of paths) {
    const hash = pathHash(path);
    addRef.run(knowledge, project, hash, numberOf(hash, path), walkSeq);
  }
}

/** Takes the path tables from the paths of a document's stored row to `wanted`, those of its derived one. */
export function indexPaths(
  db: DatabaseSync,
  removed: ProjectionRow | undefined,
  added: ProjectionRow | undefined,
  wanted: readonly string[],
): void {
  const [from, to] = [removed && placeOf(removed), added && placeOf(added)];
  const stays = from?.project === to?.project && from?.walkSeq === to?.walkSeq;
  if (stays && Buffer.from(removed!.paths as Uint8Array).equals(added!.paths as Uint8Array)) return;
  const held = from ? heldPaths(db, from, removed!.paths as Uint8Array) : [];
  const [kept, next] = [new Set(held.map((row) => row.path)), new Set(wanted)];
  if (from) removePaths(db, from, stays ? held.filter((row) => !next.has(row.path)) : held);
  if (to) addPaths(db, to, stays ? wanted.filter((path) => !kept.has(path)) : wanted);
}
