import { parseListSearchTerms } from "@work-intelligence/core";
import { SESSION_COLUMN_SQL } from "./query/single-candidate.js";

/** The condition of an outstanding item search, for every read of the items. */
export interface ItemTextFilter {
  /** Conditions on an item `i`, or nothing when `q` has no word. */
  where: string;
  parameters: string[];
  /** The words as a cursor is bound to them; nothing without words, so such a cursor is one of the unsearched list. */
  bound: { q?: string[] };
  /** What the answer says of the words it did not use. */
  said: { warnings?: string[] };
}

const holdsWord = (text: string) => `instr(LOWER(${text}), ?) > 0`;
/** The title is read only for a word the text lacks. */
const WORD_SQL = `AND (${holdsWord("i.text")} OR ${holdsWord(SESSION_COLUMN_SQL("i", "title", "source_session_id"))})`;

/**
 * An item matches when each word of `q`, by the rule of the other lists (`parseListSearchTerms`), is in its text or in
 * the title of its source Session.
 */
export function itemTextFilter(q: string | undefined): ItemTextFilter {
  const { terms, warnings } = parseListSearchTerms(q ?? "");
  return {
    where: terms.map(() => WORD_SQL).join(" "),
    parameters: terms.flatMap((term) => [term, term]),
    bound: terms.length ? { q: terms } : {},
    said: warnings.length ? { warnings } : {},
  };
}
