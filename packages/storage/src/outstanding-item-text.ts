import { parseListSearchTerms } from "@work-intelligence/core";

/** The condition of an outstanding item search, for every read of the items. */
export interface ItemTextFilter {
  /** Conditions on `i.text`, or nothing when `q` has no word. */
  where: string;
  parameters: string[];
  /** The words as a cursor is bound to them; nothing without words, so such a cursor is one of the unsearched list. */
  bound: { q?: string[] };
  /** What the answer says of the words it did not use. */
  said: { warnings?: string[] };
}

/** An item matches when its text holds every word of `q`, by the rule of the other lists (`parseListSearchTerms`). */
export function itemTextFilter(q: string | undefined): ItemTextFilter {
  const { terms, warnings } = parseListSearchTerms(q ?? "");
  return {
    where: terms.map(() => "AND instr(LOWER(i.text), ?) > 0").join(" "),
    parameters: terms,
    bound: terms.length ? { q: terms } : {},
    said: warnings.length ? { warnings } : {},
  };
}
