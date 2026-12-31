import { storedListSql } from "./cites-sessions.js";
import { wellFormed } from "./outstanding-item-membership.js";
import { holdsWordSql } from "./search-fold.js";

/**
 * SQL for whether a value of a stored JSON list holds a word, which `listWordParameters` binds. JSON writes a quote or a
 * backslash in a value as two characters, so the values are what is compared; a list that cannot hold the word is not
 * taken apart. A character has one spelling in JSON text without `\\u` and `\\/`, and escape(fold(v)) = fold(escape(v)),
 * so a value holds the word only if the text holds the word escaped, or one of those two, which an import by 1.7.36 or
 * earlier kept as its file had them.
 */
export function listHoldsWordSql(column: string): string {
  return `((${holdsWordSql(column)} OR instr(${column}, '\\u') > 0 OR instr(${column}, '\\/') > 0)
    AND EXISTS (SELECT 1 FROM json_each(${storedListSql(column)}) listed WHERE ${holdsWordSql("listed.value")}))`;
}

export function listWordParameters(term: string): [escaped: string, term: string] {
  return [JSON.stringify(wellFormed(term)).slice(1, -1), term];
}
