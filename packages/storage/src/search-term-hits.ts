/* The words of a query in the full-text index: what each weighs in the ranking, and which chunks hold it. */
import type { DatabaseSync } from "node:sqlite";
import { ftsTermExpression } from "./search-text.js";

export interface QueryTermHits {
  /** One weight per term: ln(1 + (N - n + 0.5) / (n + 0.5)), of N chunks, n of which hold the term. Always above 0. */
  idf: number[];
  /** One test per term, for the chunks that hold any of them, asked in ascending order. */
  holds: Array<(chunkId: number) => boolean>;
}

function weights(db: DatabaseSync, hits: number[]): number[] {
  // The full-text table's own list of its rows: the narrowest B-tree with one row each.
  const { chunks } = db.prepare("SELECT COUNT(*) AS chunks FROM search_fts_docsize").get() as { chunks: number };
  return hits.map((count) => Math.log(1 + (chunks - count + 0.5) / (count + 0.5)));
}

/** Whether an ascending list holds an id, for ids asked in ascending order: one merge, O(list + ids) for all of them. */
function ascendingMembership(ids: readonly number[]): (id: number) => boolean {
  let next = 0;
  return (id) => {
    while (next < ids.length && ids[next]! < id) next += 1;
    return ids[next] === id;
  };
}

/**
 * `found` is whether a chunk in the scope of the query holds any of the terms. Without one only the weights are asked
 * for, which SQL counts faster than it lists. The weight of a single term is a factor of both sides of every coverage,
 * so it is 1 and nothing is read.
 */
export function readTermHits(db: DatabaseSync, terms: string[], found: boolean): QueryTermHits {
  if (terms.length === 1) return { idf: [1], holds: [() => true] };
  if (!found) {
    const count = db.prepare("SELECT COUNT(*) AS count FROM search_fts WHERE search_fts MATCH ?");
    const hits = terms.map((term) => (count.get(ftsTermExpression(term)) as { count: number }).count);
    return { idf: weights(db, hits), holds: terms.map(() => () => false) };
  }
  // One row of text: a row object per hit costs several times the match itself. The count says how many it stands for.
  const list = db.prepare(
    "SELECT COUNT(*) AS count, json_group_array(id) AS ids FROM (SELECT rowid AS id FROM search_fts WHERE search_fts MATCH ? ORDER BY rowid)",
  );
  const lists = terms.map((term) => list.get(ftsTermExpression(term)) as { count: number; ids: string });
  return {
    idf: weights(
      db,
      lists.map(({ count }) => count),
    ),
    holds: lists.map(({ ids }) => ascendingMembership(JSON.parse(ids) as number[])),
  };
}
