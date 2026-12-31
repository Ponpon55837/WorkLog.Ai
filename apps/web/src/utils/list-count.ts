import { t, type MessageKey } from "../i18n";
import { formatCount } from "./format";

export interface ListedRows {
  listed: number;
  /** Every row the same conditions match, as the server counted them; none while it is not known. */
  total: number | null | undefined;
  /** The rows listed are known to be all there are, so their number is the total. */
  complete: boolean;
}

/** The sentence of a list that shows a part: `part` gets `{shown}` and `{count}`, `maybe` only `{shown}`. */
export interface ListSentences {
  part: MessageKey;
  maybe?: MessageKey;
}

export interface ListCount {
  /** The number for a heading; none when nobody knows it. */
  count: number | undefined;
  /** What stands by a list that shows only a part; empty for a whole one. */
  note: string;
}

/**
 * What is said of how long a list is. Mathematical rule: count = total ?? (complete ? listed : unknown), and the list is
 * a part exactly when listed < count, or may be one when the count is unknown.
 */
export function listCount({ listed, total, complete }: ListedRows, sentences?: ListSentences): ListCount {
  const count = total ?? (complete ? listed : undefined);
  const shown = formatCount(listed);
  if (count === undefined) {
    return { count, note: sentences?.maybe && listed > 0 ? t(sentences.maybe, { shown }) : "" };
  }
  return { count, note: sentences && listed < count ? t(sentences.part, { shown, count: formatCount(count) }) : "" };
}
