import { storedListSql } from "./cites-sessions.js";
import { holdsWordSql } from "./search-fold.js";

/**
 * SQL for whether a value of a stored JSON list holds a word, which is bound to both of its `?`. JSON escapes a quote or
 * a backslash, so the values are what is compared; but in a text without a backslash each value stands as it is, so a
 * list whose text holds neither the word nor a backslash is not taken apart.
 */
export function listHoldsWordSql(column: string): string {
  return `((${holdsWordSql(column)} OR instr(${column}, '\\') > 0)
    AND EXISTS (SELECT 1 FROM json_each(${storedListSql(column)}) listed WHERE ${holdsWordSql("listed.value")}))`;
}
