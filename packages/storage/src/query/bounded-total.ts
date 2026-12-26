import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Completeness } from "@work-intelligence/core";
import { EXAMINED_ROW_LIMIT } from "./examined-rows.js";

/** A list's total: exact, or, with `totalAtLeast`, a number the list surely reaches. */
export interface BoundedTotal {
  readonly total: number;
  readonly totalAtLeast?: true;
}

/**
 * total = |{ r in candidates : listed(r) }|, over the first S candidates (`EXAMINED_ROW_LIMIT`): exact iff they end
 * there. `candidates` selects `listed` (1 or 0) per row of the list's index range, so the total is a function of the
 * facts, stored nowhere. A first page that ends the list is the list, and one that ended at S has examined what a count
 * would: neither is counted again.
 */
export function firstPageTotal(
  db: DatabaseSync,
  page: { readonly items: readonly unknown[]; readonly completeness: Completeness },
  candidates: { sql: string; parameters: readonly SQLInputValue[] },
): BoundedTotal {
  const { completeness, items } = page;
  if (completeness.state === "complete") return { total: items.length };
  if (completeness.reason === "work_budget") return { total: items.length, totalAtLeast: true };
  const row = db
    .prepare(`SELECT COUNT(*) AS examined, COALESCE(SUM(listed), 0) AS listed FROM (${candidates.sql} LIMIT ?)`)
    .get(...candidates.parameters, EXAMINED_ROW_LIMIT + 1) as { examined: number; listed: number };
  return row.examined > EXAMINED_ROW_LIMIT
    ? { total: Math.min(row.listed, EXAMINED_ROW_LIMIT), totalAtLeast: true }
    : { total: row.listed };
}
