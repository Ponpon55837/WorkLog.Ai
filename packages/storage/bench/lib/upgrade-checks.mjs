/*
 * What the upgrade bench (upgrade-scale.bench.mjs) compares and when it is red. It is apart from the bench so that
 * tests/storage/upgrade-checks.test.ts can plant each error on a small database.
 */
import { createHash } from "node:crypto";

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */
/** @typedef {{ name: string, tables: readonly string[], aggregates?: readonly string[] }} Projection */
/** @typedef {{ name: string, rows: number, empty: string[], equal: boolean }} Comparison */

/** One hash over the rows of several reads, and which of the reads had none: two empty sides are equal and prove nothing. */
function hashedReads(/** @type {DatabaseSync} */ db) {
  const hash = createHash("sha256");
  const empty = /** @type {string[]} */ ([]);
  let rows = 0;
  return {
    add(/** @type {string} */ name, /** @type {string} */ sql) {
      const before = rows;
      for (const row of db.prepare(sql).iterate()) {
        hash.update(JSON.stringify(row));
        rows += 1;
      }
      if (rows === before) empty.push(name);
    },
    digest: () => ({ sha256: hash.digest("hex"), rows, empty }),
  };
}

/**
 * Where each term of an FTS table stands: its text is not stored, so reading its rows gives only empty columns. One row
 * per term, its places joined in the engine, because reading a place per row takes four times as long.
 *
 * @param {DatabaseSync} db
 * @param {string} table
 * @param {ReturnType<typeof hashedReads>} reads
 */
function addTermPlaces(db, table, reads) {
  db.exec(`CREATE VIRTUAL TABLE temp.bench_terms USING fts5vocab(main, '${table}', 'instance')`);
  reads.add(
    `${table} terms`,
    "SELECT term, group_concat(doc || ' ' || col || ' ' || offset) AS places FROM temp.bench_terms GROUP BY term ORDER BY term",
  );
  db.exec("DROP TABLE temp.bench_terms");
}

/** The index tables (per document in id order, without ids) and where each term of the FTS table stands, hashed. */
function indexDigest(/** @type {DatabaseSync} */ db) {
  const reads = hashedReads(db);
  reads.add(
    "search_documents",
    `SELECT doc_type, doc_id, project, doc_date, file_weight, hex(chunks) AS chunks, hex(paths) AS paths
     FROM search_documents ORDER BY doc_type, doc_id`,
  );
  reads.add(
    "search_path_refs",
    `SELECT ref.knowledge, ref.project, ref.walk_seq, sp.path
     FROM search_path_refs ref JOIN search_paths sp USING (project, path_hash, n) ORDER BY 1, 2, 3, 4`,
  );
  addTermPlaces(db, "search_fts", reads);
  return reads.digest();
}

/** The tables and aggregates of one projection, hashed row by row in the order of their columns. */
function projectionDigest(/** @type {DatabaseSync} */ db, /** @type {Projection} */ projection) {
  const reads = hashedReads(db);
  const isFullText = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = ? AND sql LIKE '%USING fts5(%'");
  for (const table of [...projection.tables, ...(projection.aggregates ?? [])]) {
    if (isFullText.get(table)) {
      reads.add(table, `SELECT rowid FROM "${table}" ORDER BY rowid`);
      addTermPlaces(db, table, reads);
      continue;
    }
    const columns = db.prepare("SELECT name FROM pragma_table_info(?)").all(table);
    const order = columns.map((column) => `"${column.name}"`).join(", ");
    reads.add(table, `SELECT * FROM "${table}" ORDER BY ${order}`);
  }
  return reads.digest();
}

/**
 * Each projection as it stands, compared with what a full rebuild from the facts makes of it. `db` is a connection the
 * product opened: a rebuild calls SQL functions that only such an open registers.
 *
 * @template {Projection} P
 * @param {DatabaseSync} db
 * @param {readonly P[]} projections
 * @param {(db: DatabaseSync, projection: P) => unknown} rebuild
 * @returns {Comparison[]}
 */
export function compareWithRebuild(db, projections, rebuild) {
  const digestOf = (/** @type {P} */ projection) =>
    projection.name === "search" ? indexDigest(db) : projectionDigest(db, projection);
  const upgraded = projections.map(digestOf);
  for (const projection of projections) rebuild(db, projection);
  return projections.map((projection, index) => {
    const { sha256, rows, empty } = digestOf(projection);
    return { name: projection.name, rows, empty, equal: sha256 === upgraded[index].sha256 };
  });
}

/** @param {{ mismatchesAfterUpgrade: number[], projections: Comparison[] }} digest */
export function digestProblems({ mismatchesAfterUpgrade, projections }) {
  return [
    ...(mismatchesAfterUpgrade.some((count) => count !== 0)
      ? ["a copy differs from its source after the upgrade"]
      : []),
    ...projections.flatMap(({ name, empty, equal }) => [
      ...(empty.length > 0 ? [`projection ${name} has no rows to compare in ${empty.join(", ")}`] : []),
      ...(equal ? [] : [`projection ${name} differs from a full rebuild`]),
    ]),
  ];
}

/**
 * @param {number[]} carried the holders of each kind of hash that the old file says are to be carried
 * @param {number[][]} runs the hashes current after the upgrade, by kind, of each run
 */
export function hashHolderProblems(carried, runs) {
  return [
    ...(carried.includes(0) ? ["a kind of hash holder has none to carry, so nothing is compared of it"] : []),
    ...(runs.some((run) => run.some((count, kind) => count !== carried[kind]))
      ? ["the hashes current after the upgrade are not the ones it carries"]
      : []),
  ];
}

/** @param {unknown[]} hits of the first search after the upgrade @param {unknown[]} rebuilt the same after a rebuild */
export const compareHits = (hits, rebuilt) => ({
  resultCount: hits.length,
  matchesFullRebuild: JSON.stringify(hits) === JSON.stringify(rebuilt),
});

/** @param {ReturnType<typeof compareHits>} compared */
export function firstSearchProblems({ resultCount, matchesFullRebuild }) {
  return [
    ...(resultCount === 0 ? ["the first search found nothing, so it compares nothing"] : []),
    ...(matchesFullRebuild ? [] : ["the first search after the upgrade differs from a full rebuild"]),
  ];
}
