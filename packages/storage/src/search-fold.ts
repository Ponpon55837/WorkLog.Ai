import type { DatabaseSync } from "node:sqlite";
import { foldForSearch } from "@work-intelligence/core/fold-for-search";

const SEARCH_FOLD_FUNCTION = "wi_fold_for_search";

export function registerSearchFold(db: DatabaseSync): void {
  db.function(SEARCH_FOLD_FUNCTION, { deterministic: true }, (text) =>
    typeof text === "string" ? foldForSearch(text) : null,
  );
}

/** SQL for `foldForSearch` of a value; the cast is for a number, as `LOWER` takes one. NULL stays NULL. */
export function foldedSql(value: string): string {
  return `${SEARCH_FOLD_FUNCTION}(CAST(${value} AS TEXT))`;
}

/** SQL for whether a value holds a word of `parseListSearchTerms`, which is bound to its `?`. */
export function holdsWordSql(value: string): string {
  return `instr(${foldedSql(value)}, ?) > 0`;
}
